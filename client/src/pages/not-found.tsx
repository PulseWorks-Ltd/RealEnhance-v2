import { Card, CardContent } from "@/components/ui/card";
import { AlertCircle } from "lucide-react";

export default function NotFound() {
  return (
    <div className="min-h-screen w-full flex items-center justify-center bg-brand-light">
      <Card className="w-full max-w-md mx-4">
        <CardContent className="pt-6">
          <div className="flex mb-4 gap-2">
            <AlertCircle className="h-8 w-8 text-red-500" />
            <h1 className="text-2xl font-bold text-gray-900">Page not found</h1>
          </div>

          <p className="mt-4 text-sm text-gray-600">
            This page doesn't exist or may have moved.
          </p>

          <p className="mt-4 text-sm">
            <a href="/" className="font-medium text-emerald-700 hover:underline">
              Go to homepage
            </a>
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
